@IsTest
private class JscMigrateAccountsBatchTest {
    @testSetup
    static void makeData() {
        insert new List<Account>{ 
            new Account(Name = 'JSC Migrate 1'), 
            new Account(Name = 'JSC Migrate 2') 
        };
    }

    @IsTest
    static void migratesAllAccounts() {
        Test.startTest();
        Database.executeBatch(new JscMigrateAccountsBatch());
        Test.stopTest();

        System.Assert.areEqual(2, [SELECT COUNT() FROM Account WHERE Description = 'Migrated'], 'all accounts migrated');
    }
}
